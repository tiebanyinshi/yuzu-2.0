# 文档索引

入口是根目录的 [`AGENTS.md`](../AGENTS.md)（每个会话整份读，按任务指到专题文档），项目介绍在根目录的 [`README.md`](../README.md)。`docs/` 里有三百多份文档，不用通读，按要做的事找：

| 要做什么 | 读哪份 |
| --- | --- |
| 弄清谁做什么、PR 怎么开、怎么合并、做完怎么收尾 | [`COLLAB.md`](COLLAB.md) · [`MERGE_FLOW.md`](MERGE_FLOW.md) · [`WORKSPACE.md`](WORKSPACE.md) |
| 看现在做到哪、里程碑、迁移号登记 | [`ROADMAP.md`](ROADMAP.md)（第 1、7 节） |
| 查店主定过什么、还有什么没定 | [`PENDING_DECISIONS.md`](PENDING_DECISIONS.md)（很大，按决定编号或模块名搜，不通读） |
| 写服务端写入、迁移 | [`LOCKING.md`](LOCKING.md) · [`CONVENTIONS.md`](CONVENTIONS.md) |
| 改价格、名称、上下架，迁走一类数据 | [`DATA_CONSUMERS.md`](DATA_CONSUMERS.md) |
| 写页面 | [`DEVICES.md`](DEVICES.md) · [`DESIGN.md`](DESIGN.md) · [`UI_CRAFT.md`](UI_CRAFT.md) |
| 跑起来、测、交 PR | [`DEVELOPMENT.md`](DEVELOPMENT.md) · [`COMMANDS.md`](COMMANDS.md) · [`TESTING.md`](TESTING.md) · [`VERIFICATION.md`](VERIFICATION.md) · [`REVIEW.md`](REVIEW.md) |
| 找某个模块的设计 | 下面「模块设计与专题」，按文件名找；带版本号的是那一版动工时的设计 |
| 查以前怎么回事 | 交接说明（`HANDOFF_*`）、[`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)、[`ROADMAP_MIGRATIONS.md`](ROADMAP_MIGRATIONS.md)、[发版记录](releases/README.md) |

读之前先看它是哪一种：

- **现行规范**：随代码更新。和别的文档不一致时以它为准。
- **模块设计与专题**：某个模块、某一版的设计稿与实现说明。模块改了要跟着改；里面标着版本号的是那一版动工时的设计，后来的整改看更新的那一份。
- **快照**：交接说明、排期、路线图分卷、更新记录分卷。写的是当时的状态，写完不再改，**不要当成现在的规则**。

新加文档：文件第一行写「# 标题」，然后跑 `npm run check:docs -- --fix`，下面的清单会自动更新（CI 核对）。归到哪一组按文件名定（`scripts/check-docs.mjs` 的 `classifyDoc`）：`HANDOFF_` 开头的是交接说明，`SCHEDULE_`、`ROADMAP_` 开头的是排期与路线图分卷，`DEPLOY_`、`RELEASE_` 开头的是部署与发版，`MP_` 开头的是小程序线，其余算模块设计。长期文档长得读不完时照 `ROADMAP.md` 开头的办法分卷：现行的留在原文件、节号不变，旧的原样搬到分卷。

<!-- docs-index:start（由 npm run check:docs -- --fix 生成，不要手改） -->

## 现行规范（写代码前按需读，随代码更新）

- [`COLLAB.md`](COLLAB.md)：协作约定（专题）：分工、需求来源、分支与 PR、合并、版本标签、评论
- [`WORKSPACE.md`](WORKSPACE.md)：云端开发与本地交接
- [`MERGE_FLOW.md`](MERGE_FLOW.md)：多会话并行开发：会话收尾、合并列车、登记不抢同一个文件（方案，店主 2026-12-10）
- [`REVIEW.md`](REVIEW.md)：代码审查（店主 2026-12-02：灵活、快速、自适应，以瘦身为主，省 token）
- [`VERIFICATION.md`](VERIFICATION.md)：验证体系（店主 2026-12-05）
- [`ROADMAP.md`](ROADMAP.md)：柚子 yuzu 推进路线（ROADMAP）
- [`PENDING_DECISIONS.md`](PENDING_DECISIONS.md)：待确认经营事项
- [`LOCKING.md`](LOCKING.md)：加锁顺序（按模块）
- [`CONVENTIONS.md`](CONVENTIONS.md)：开发约定（专题）
- [`COMMANDS.md`](COMMANDS.md)：常用命令
- [`DEVELOPMENT.md`](DEVELOPMENT.md)：开发指南与模块地图
- [`TESTING.md`](TESTING.md)：测试与 CI（飞书需求 RQ-008，v0.7.18 定稿；2026-11-20 改成按改动与风险挑选，见第 6 节；8.3.6 瘦身提速，见第 7 节）
- [`DEVICES.md`](DEVICES.md)：目标设备（店主 2026-11-18）
- [`DESIGN.md`](DESIGN.md)：柚子设计语言
- [`UI_V8016.md`](UI_V8016.md)：后台整体 UI 优化 · 动效套件（8.0.16）
- [`UI_CRAFT.md`](UI_CRAFT.md)：界面手艺规范（2026-12-04 吸收 5 套 UI skill）
- [`IA_V8017.md`](IA_V8017.md)：后台架构重新整理 · 信息架构方案（8.0.17）
- [`GOVERNANCE.md`](GOVERNANCE.md)：工程治理 · 让 AI 能长期开发 yuzu（三期）
- [`SKILLS.md`](SKILLS.md)：skill 管理：名册、质量标准与周检（店主 2026-12-12）
- [`EVOLUTION.md`](EVOLUTION.md)：进化线：柚子从真实使用里自己找问题、自己改、自己评测（店主 2026-12-11 立项）

## 模块设计与专题（设计稿与实现说明；模块改了要跟着改）

- [`ACADEMY.md`](ACADEMY.md)：汤崎学堂 · 员工培训体系（店主 2026-11-27）
- [`ACADEMY_PACKS.md`](ACADEMY_PACKS.md)：汤崎学堂 · 内置课件清单与核对单
- [`ACCOUNT_UNIFY.md`](ACCOUNT_UNIFY.md)：柚子饭堂搬进 WCP：唯一账号、过渡期登录与原账号删除（方案）
- [`AI_V8022.md`](AI_V8022.md)：8.0.22 设计 · AI 辅助（MD-D）
- [`ALLINPAY.md`](ALLINPAY.md)：通联支付接入（扫码枪直连、POS 刷卡、小程序支付、全电发票）
- [`APPROVALS.md`](APPROVALS.md)：审批中心（v0.7.30）
- [`APPROVAL_V4.md`](APPROVAL_V4.md)：业财法审批流（V4.0，P01–P07）
- [`BACKEND_REVIEW_V8148.md`](BACKEND_REVIEW_V8148.md)：后端评估与加固（8.1.48）
- [`BENEFITS.md`](BENEFITS.md)：会员体系 v2 第二期：本店权益自动发放（v0.7.24 设计稿）
- [`BLOB_OFFLOAD.md`](BLOB_OFFLOAD.md)：附件存到库外、备份减负：设计（#157，QM14）
- [`BLOB_OFFLOAD_S3_S7.md`](BLOB_OFFLOAD_S3_S7.md)：附件存到库外 S3–S7 · 执行说明（交给店主本地的开发 AI）
- [`BOARDS.md`](BOARDS.md)：四个板块：CRM、ERP、WCP、Design（店主 2026-11-24）
- [`BUDGET_INVOICES.md`](BUDGET_INVOICES.md)：费用预算与进项发票台账（8.0.3）· 设计稿
- [`CANTEEN.md`](CANTEEN.md)：员工食堂 · 柚子饭堂
- [`CAPACITY.md`](CAPACITY.md)：容量：一家店 1000 人同时在线
- [`CASHIER.md`](CASHIER.md)：收银完善（v0.7.6 起）
- [`CASHIER_DISCOUNT_WCP.md`](CASHIER_DISCOUNT_WCP.md)：收银台优惠权限重构（WCP 四层级 + 每单总额统一池 + 券/会员折扣同享开关）
- [`CASHIER_GIFTS.md`](CASHIER_GIFTS.md)：按摩礼遇与水吧赠饮（店主 2026-12-12 至 12-13）
- [`CASHIER_MERGE.md`](CASHIER_MERGE.md)：收银合并：把同事做的收银员工作台对照进柚子
- [`CASHIER_RESCUE.md`](CASHIER_RESCUE.md)：收银台抢救（店主 2026-12-05）
- [`CASHIER_REVAMP.md`](CASHIER_REVAMP.md)：收银台改版（店主 2026-12-07，CX00–CX77）
- [`CASHIER_V8326.md`](CASHIER_V8326.md)：发卡台与收银台优化（8.3.26 起，收银台测试提需 I01–I24）
- [`CONCIERGE.md`](CONCIERGE.md)：管家部 · 8.0.12
- [`CONCIERGE_LINKS.md`](CONCIERGE_LINKS.md)：管家部与会员、资源系统联动
- [`CONTRACTS.md`](CONTRACTS.md)：合同与法务审查（v0.7.31）
- [`COST_CARDS.md`](COST_CARDS.md)：成本卡系统
- [`COUPONS.md`](COUPONS.md)：券与会员权益（v0.7.20，飞书需求 RQ-006 后半；定稿）
- [`CRM_ROOM_FLOW.md`](CRM_ROOM_FLOW.md)：CRM 房态流程优化（店主 2026-12-08）
- [`CS_REVIEWS.md`](CS_REVIEWS.md)：CRM「客服」板块 · 差评评查与部门联动（2026-12-09）
- [`DATA_CONSUMERS.md`](DATA_CONSUMERS.md)：价格、名称、上下架：谁在写、谁在读、写完刷哪里
- [`DATA_DICTIONARY.md`](DATA_DICTIONARY.md)：数据字典
- [`DB_REVIEW_V8147.md`](DB_REVIEW_V8147.md)：数据库 Schema 评估与整改（8.1.47）
- [`DEPT_ASSETS.md`](DEPT_ASSETS.md)：部门资产：分类、位置、入库、申购、盘点、每月成本
- [`DEPT_ITEMS.md`](DEPT_ITEMS.md)：部门自己的东西：看成员、虚拟资产、退库、终止
- [`DEPT_ORG.md`](DEPT_ORG.md)：每个部门一个小仓：部门档案跟着组织架构
- [`DESKS_V8115.md`](DESKS_V8115.md)：8.1.15 · 前台拆成发卡台与收银台
- [`DINING_BUFFET_ROOM.md`](DINING_BUFFET_ROOM.md)：餐厅：自助餐与包房点餐、厨房打印与防漏单（店主 2026-12-06）
- [`DINING_ROOM_SETS.md`](DINING_ROOM_SETS.md)：餐饮菜单与包房套餐：三餐分级、楼层隔离、包房菜品管理、拆分等叫（店主 2026-12-12）
- [`DINING_V8115.md`](DINING_V8115.md)：8.1.15 餐饮：桌台动作、台账合并退菜、出品口下单权限与房号备注（《浴族系统需求汇总》块 B）
- [`DINING_V817.md`](DINING_V817.md)：8.1.7 餐饮分区与点菜单（店主 2026-11-18）
- [`DISHES_V8115.md`](DISHES_V8115.md)：8.1.15 菜品管理（《浴族系统需求汇总》餐饮第 4 条）
- [`DISHES_V8117.md`](DISHES_V8117.md)：8.1.17 菜品补完：做法分组与加价、选规格、退主菜带加料、平板选做法、排序与删除、套餐出品与换菜
- [`DISH_SKU_MATRIX.md`](DISH_SKU_MATRIX.md)：菜品 SKU 表：一张表配完一道菜，重复的设置只留一处（店主 2026-12-14）
- [`DISH_UNIFY.md`](DISH_UNIFY.md)：菜品理顺：一个口上传、一处改菜、电子菜单只排版（店主 2026-12-13）
- [`EMENU.md`](EMENU.md)：点餐系统 · 平板电子菜单（8.0.10）
- [`EMENU_BUFFET_DRINKS.md`](EMENU_BUFFET_DRINKS.md)：平板免密选区点单与全区域酒水另收费
- [`EMENU_DISH_POOL_1213.md`](EMENU_DISH_POOL_1213.md)：电子菜单选菜的下拉：来源提示、上下架实时跟上、搜索与按餐段筛（8.4.x）
- [`EMENU_MENUS.md`](EMENU_MENUS.md)：电子菜单与平板点餐：上新四步、建菜单一键导入、服务员开台（店主 2026-12-14）
- [`EMENU_STUDIO_1211.md`](EMENU_STUDIO_1211.md)：工作台多选对齐、删除与撤回、返回上一版；后台删菜、页面预览与裁切（8.4.x）
- [`EMENU_STUDIO_1212.md`](EMENU_STUDIO_1212.md)：工作台优化：左上角字标换品牌部原图、任何元素都能删（8.4.x）
- [`EMENU_STUDIO_1215.md`](EMENU_STUDIO_1215.md)：工作台优化：复制粘贴、文本框跟着字、顶对齐、添加版式（8.4.x）
- [`EMENU_STUDIO_1216.md`](EMENU_STUDIO_1216.md)：工作台：只在某一页的文字、每份菜单的氛围大图、自定义版式（8.5.x）
- [`EMENU_STUDIO_1217.md`](EMENU_STUDIO_1217.md)：工作台预览：任选菜单、门店的几点、全部能点（8.5.x）
- [`EMENU_STUDIO_1219.md`](EMENU_STUDIO_1219.md)：工作台优化：选中框不压字、段间距、版式里新增图文与文案、复制粘贴（8.5.x）
- [`ERP.md`](ERP.md)：ERP 独立工作区（含 SCM）
- [`ERP_PURCHASING.md`](ERP_PURCHASING.md)：ERP 采购五项（v0.7.29）· 设计稿
- [`ERP_ROUND2.md`](ERP_ROUND2.md)：供应链二次整改：草稿箱、部门表格导入、集采模板最终版
- [`ERP_SUPPLY_1209.md`](ERP_SUPPLY_1209.md)：ERP 供应链模块优化（店主 2026-12-09）
- [`ERP_V11.md`](ERP_V11.md)：ERP V1.1 物品档案、收货、单价保密与预警（8.3.12 起）
- [`ERP_V8020.md`](ERP_V8020.md)：8.0.20 设计 · 进销存做深 + 客房点餐、会员联动房价
- [`ERP_V807.md`](ERP_V807.md)：8.0.7 · 剩下的开发一版做完（A1–A4）
- [`ERP_V8110.md`](ERP_V8110.md)：8.1.10 ERP 采购：核库转领用、急采后补合同
- [`ERP_V8120.md`](ERP_V8120.md)：8.1.20 出入库台账（库存页面导入台账调整）
- [`ERP_V819.md`](ERP_V819.md)：8.1.9 · ERP 供应链：零采备用金面板与库管入库
- [`EXPENSES.md`](EXPENSES.md)：费用报销与备用金（v0.7.7 起，飞书需求 RQ-005）
- [`FACE_V2.md`](FACE_V2.md)：人脸 2.0：真实的人脸录入、刷脸打卡与活体
- [`FINANCE_V8021.md`](FINANCE_V8021.md)：8.0.21 设计 · 财务与合同做深
- [`FLOORPLAN.md`](FLOORPLAN.md)：底图转换（RQ-004 第二段，v0.7.15）
- [`FLOORPLAN_FINISH.md`](FLOORPLAN_FINISH.md)：平面图收尾（v0.7.19，定稿）：开单即占用、对客导览、PDF 底图、图纸治理
- [`FLOW_MAP.md`](FLOW_MAP.md)：功能地图 · 收银结账、会员充值、仓库入库与 ERP SKU
- [`FLOW_V8017.md`](FLOW_V8017.md)：ERP 流程图 · 采购从提需求到付款（8.0.17）
- [`FRONTDESK_RISK_V8115.md`](FRONTDESK_RISK_V8115.md)：8.1.15 追加 · 前台：NFC 发牌、发牌前风控、发牌后异常处置（块 A）
- [`FRONTDESK_TAGS_V8127.md`](FRONTDESK_TAGS_V8127.md)：手牌管理：批量规则、修改删除、暂停 / 维修（店主 2026-11-24）
- [`FRONTDESK_V808.md`](FRONTDESK_V808.md)：8.0.8 前台整改（钟房、收银、派对房、预约、餐饮、客房）
- [`FRONTDESK_V8117.md`](FRONTDESK_V8117.md)：8.1.17 · 前台、桌台、退菜、本店价、流水（BW-1、BW-2、BW-3 发卡台、BW-4、BW-11、BW-12）
- [`FRONTLINE.md`](FRONTLINE.md)：前端线：前台一线三页整页换新（店主 2026-12-01 立项）
- [`FRONTLINE_API_PRIORITY.md`](FRONTLINE_API_PRIORITY.md)：前端线 157 项服务端补项 · 优先级草案（待需求方、店主定）
- [`FRONTLINE_BAR.md`](FRONTLINE_BAR.md)：前端线：吧台验收单（第三波第 5–6 组）
- [`FRONTLINE_BAR_API.md`](FRONTLINE_BAR_API.md)：前端线：吧台要主线补的接口（第三波第 5–6 组，11 项）
- [`FRONTLINE_CARD_TEST.md`](FRONTLINE_CARD_TEST.md)：新版一线页面 · 门店真读卡器滴卡清单
- [`FRONTLINE_CASHIER.md`](FRONTLINE_CASHIER.md)：前端线：收银台验收单（8.3.0）
- [`FRONTLINE_CASHIER_API.md`](FRONTLINE_CASHIER_API.md)：前端线：收银台要主线补的接口（8.3.0 起，18 项）
- [`FRONTLINE_CLOCKROOM.md`](FRONTLINE_CLOCKROOM.md)：前端线：钟房验收单（第二波）
- [`FRONTLINE_CLOCKROOM_API.md`](FRONTLINE_CLOCKROOM_API.md)：前端线：钟房要主线补的接口（第二波，8 项）
- [`FRONTLINE_COMPLAINTS.md`](FRONTLINE_COMPLAINTS.md)：前端线：客诉台账验收单（第三波第 2 组）
- [`FRONTLINE_COMPLAINTS_API.md`](FRONTLINE_COMPLAINTS_API.md)：前端线：客诉台账要主线补的接口（第三波第 2 组，9 项）
- [`FRONTLINE_FRONTDESK.md`](FRONTLINE_FRONTDESK.md)：前端线：发卡台验收单（8.3.0）
- [`FRONTLINE_FRONTDESK_API.md`](FRONTLINE_FRONTDESK_API.md)：前端线：发卡台要主线补的接口（8.3.0，12 项）
- [`FRONTLINE_KITCHEN.md`](FRONTLINE_KITCHEN.md)：前端线：后厨出品验收单（第三波第 2–4 组）
- [`FRONTLINE_KITCHEN_API.md`](FRONTLINE_KITCHEN_API.md)：前端线：后厨出品要主线补的接口（第三波第 2–4 组，13 项）
- [`FRONTLINE_LEISURE.md`](FRONTLINE_LEISURE.md)：前端线：休闲娱乐验收单（第三波第 1 组）
- [`FRONTLINE_LEISURE_API.md`](FRONTLINE_LEISURE_API.md)：前端线：休闲娱乐要主线补的接口（第三波第 1 组，3 项）
- [`FRONTLINE_LOCKER.md`](FRONTLINE_LOCKER.md)：前端线：柜况验收单（第三波第 5–6 组）
- [`FRONTLINE_LOCKER_API.md`](FRONTLINE_LOCKER_API.md)：前端线：柜况要主线补的接口（第三波第 5–6 组，7 项）
- [`FRONTLINE_MEALGATE.md`](FRONTLINE_MEALGATE.md)：前端线：餐厅入口验收单（第三波）
- [`FRONTLINE_MEALGATE_API.md`](FRONTLINE_MEALGATE_API.md)：前端线：餐厅入口要主线补的接口（第三波，6 项）
- [`FRONTLINE_MERGE.md`](FRONTLINE_MERGE.md)：新老页面合并：店主 2026-12-02 定的
- [`FRONTLINE_ORDER.md`](FRONTLINE_ORDER.md)：前端线：点单验收单（8.3.0）
- [`FRONTLINE_ORDER_API.md`](FRONTLINE_ORDER_API.md)：前端线：点单要主线补的接口（8.3.0，14 项）
- [`FRONTLINE_POOL.md`](FRONTLINE_POOL.md)：前端线：泡池验收单（第三波第 5–6 组）
- [`FRONTLINE_POOL_API.md`](FRONTLINE_POOL_API.md)：前端线：泡池要主线补的接口（第三波第 5–6 组，6 项）
- [`FRONTLINE_ROOMS.md`](FRONTLINE_ROOMS.md)：前端线：房态验收单（第二波）
- [`FRONTLINE_ROOMS_API.md`](FRONTLINE_ROOMS_API.md)：前端线：房态要主线补的接口（第二波，13 项）
- [`FRONTLINE_SCREENS.md`](FRONTLINE_SCREENS.md)：前端线：大屏验收单（第三波第 5–6 组）
- [`FRONTLINE_SCREENS_API.md`](FRONTLINE_SCREENS_API.md)：前端线：大屏要主线补的接口（第三波第 5–6 组，10 项）
- [`FRONTLINE_SOLDOUT.md`](FRONTLINE_SOLDOUT.md)：前端线：沽清验收单（第三波第 1 组）
- [`FRONTLINE_SOLDOUT_API.md`](FRONTLINE_SOLDOUT_API.md)：前端线：沽清要主线补的接口（第三波第 1 组，4 项）
- [`FRONTLINE_TABLES.md`](FRONTLINE_TABLES.md)：前端线：桌台验收单（第三波第 3 组）
- [`FRONTLINE_TABLES_API.md`](FRONTLINE_TABLES_API.md)：前端线：桌台要主线补的接口（第三波第 3 组，12 项）
- [`FRONTLINE_TABLET.md`](FRONTLINE_TABLET.md)：前端线：平板点餐与上菜验收单（第三波第 2–4 组）
- [`FRONTLINE_TABLET_API.md`](FRONTLINE_TABLET_API.md)：前端线：平板点餐与上菜要主线补的接口（第三波第 2–4 组，11 项）
- [`FUTIAN_1126.md`](FUTIAN_1126.md)：福田店餐饮与房态中心整改（2026-11-26）
- [`FUTIAN_MIGRATION.md`](FUTIAN_MIGRATION.md)：福田店老数据迁移：核对、配置与导入步骤
- [`GF_V2_BATCH1.md`](GF_V2_BATCH1.md)：业财法 V2.0 第 1 批：授权回避、付款换户（A、B）
- [`GIFTS_V819.md`](GIFTS_V819.md)：8.1.9 · 全局签赠（签赠券、授权人、签赠台账）
- [`GROUP_DEAL_PRICE.md`](GROUP_DEAL_PRICE.md)：团队套餐每人优惠价、预订成交价与总价确认单（店主 2026-12-11）
- [`GUEST_PENDING.md`](GUEST_PENDING.md)：客人待处理、手牌待处理
- [`HARDWARE.md`](HARDWARE.md)：硬件连接（飞书需求 RQ-001，v0.7.21，迁移 `038`）
- [`INBOUND.md`](INBOUND.md)：库存入库优化：扫码查物品、入库到货架、整单录入（店主 2026-12-07）
- [`INTEGRATIONS_V8021.md`](INTEGRATIONS_V8021.md)：8.0.21 设计 · 对外接口（支付直连、平台验券、OTA、开票与银企直连的适配器）
- [`ITEM_ROOM_GROUPS.md`](ITEM_ROOM_GROUPS.md)：按摩项目分类（店主 2026-12-18）
- [`KIDS_REGISTRATION.md`](KIDS_REGISTRATION.md)：发卡台登记 1 米以下儿童（店主 2026-12-17）
- [`KITCHEN_ATTENTION.md`](KITCHEN_ATTENTION.md)：后厨出单机「注意项」与吧台去掉旧版取餐叫号
- [`KITCHEN_OVERVIEW.md`](KITCHEN_OVERVIEW.md)：后厨总览（8.3.89 起，店主 2026-12-05；8.4.7 加损耗快记、备菜到期）
- [`LEDGER.md`](LEDGER.md)：采购台账、四个视图与 12 条账目自检（v0.7.9，飞书需求 RQ-005 第三步）
- [`LEGACY_LEDGER.md`](LEGACY_LEDGER.md)：8–10 月旧账只读对照（v0.7.10，飞书需求 RQ-005 收尾）
- [`LINGYU_AUDIT_V8137.md`](LINGYU_AUDIT_V8137.md)：8.1.37 对照「领浴」问题表：修缺陷、加防护
- [`LOCKERS_V8149.md`](LOCKERS_V8149.md)：柜况与智能柜锁接口（8.1.49；第 6 节 M1 手牌发卡器，店主 2026-11-27）
- [`MALL_V8131.md`](MALL_V8131.md)：采购商城 V1.1 对接（8.1.31，yuzu 侧）
- [`MALL_V8132.md`](MALL_V8132.md)：采购商城并进柚子（8.1.32）
- [`MALL_V8150.md`](MALL_V8150.md)：8.1.50 · 采购商城：逛电商的感觉、商品图、排到采购第一项
- [`MALL_V8151.md`](MALL_V8151.md)：8.1.51 · 采购商城试点：定制 / 非定制、原单补资料、BP 接单与成交方案、收货待补
- [`MALL_V826.md`](MALL_V826.md)：8.2.6 · 采购商城 v0.2：分批发配、退回补资料、终止申购、收货待判
- [`MASCOT.md`](MASCOT.md)：看板娘「柚子」（第二版：手绘动画，待店主确认）
- [`MASSAGE_CATEGORY_UNIFICATION.md`](MASSAGE_CATEGORY_UNIFICATION.md)：按摩及助浴项目分类统一方案（需求设计稿）
- [`MEMBERSHIP.md`](MEMBERSHIP.md)：会员体系 v2（设计稿；店主 2026-11-03 两次答复后修订；第一期 v0.7.23 已按本稿实现，见第 14 节）
- [`MEMBERSHIP_FINISH.md`](MEMBERSHIP_FINISH.md)：会员体系收尾（v0.7.26）
- [`MEMBERSHIP_P3.md`](MEMBERSHIP_P3.md)：会员体系 v2 第三期：会员折扣、邀请体验与赠送会籍（v0.7.25）
- [`MEMBERSHIP_V804.md`](MEMBERSHIP_V804.md)：会员体系整改（8.0.4 设计稿）
- [`MEMBERS_V8115.md`](MEMBERS_V8115.md)：8.1.16 会员中心：建档先选卡类型、表单字段补全
- [`MENU_CONFIG.md`](MENU_CONFIG.md)：餐饮与电子菜单后台优化（菜单配置）
- [`MULTISTORE_V8022.md`](MULTISTORE_V8022.md)：8.0.22 设计 · 多门店、多店多仓、多公司主体（MD-A、MD-B、MD-C）
- [`NETCAFE.md`](NETCAFE.md)：网吧管理系统：无盘用现成的，游戏菜单与计费自研
- [`OA.md`](OA.md)：OA 办公：考勤打卡、审批、即时通讯、工资条（店主 2026-11-22）
- [`OA_APPROVAL_V2.md`](OA_APPROVAL_V2.md)：OA 审批流程管理 2.0（8.3.64）
- [`OA_MOBILE.md`](OA_MOBILE.md)：员工办公 v1.1（PC + 手机 H5）
- [`OLD_STOCK.md`](OLD_STOCK.md)：旧货入库、旧货出库（临时入口）与待补资料
- [`ORDERS_V8015.md`](ORDERS_V8015.md)：订单查询与部门项目明细（8.0.15）
- [`PATROL_V809.md`](PATROL_V809.md)：安保巡场与员工工作台（8.0.9）
- [`PAYMENTS.md`](PAYMENTS.md)：付款流（v0.7.32）
- [`PLAY_PASS.md`](PLAY_PASS.md)：6 小时浴票 + 畅玩券（店主 2026-12-10）
- [`PORTAL.md`](PORTAL.md)：系统门户页（店主 2026-11-24）
- [`POSITIONS_V8118.md`](POSITIONS_V8118.md)：组织架构与岗位（8.1.18）
- [`PRICE_CATALOG.md`](PRICE_CATALOG.md)：价目表录入（汤崎宝安全品类价目表 1119）
- [`PRICE_V8134.md`](PRICE_V8134.md)：8.1.34 价目重构：只认「全品类价目表」
- [`PRINT_DESIGN.md`](PRINT_DESIGN.md)：标签与票据：版式与饮品扫码页
- [`PRODUCT_LIBRARY.md`](PRODUCT_LIBRARY.md)：商品库：消费类目统一建档与 SKU 编码（店主 2026-12-11）
- [`PURCHASING_V801.md`](PURCHASING_V801.md)：采购组整改需求（8.0.1）
- [`REQUISITIONS.md`](REQUISITIONS.md)：部门采购需求单、采购单的图片与规格（v0.7.8，飞书需求 RQ-005 第二步）
- [`RESILIENCE_V813.md`](RESILIENCE_V813.md)：8.1.3 · 代码整洁与网络波动防护
- [`ROOMMAP.md`](ROOMMAP.md)：房态图（RQ-004 第三段，v0.7.16）与第一级实时位置（v0.7.17）
- [`ROOMS.md`](ROOMS.md)：S7 客房（v0.7.4）
- [`ROOM_BILLING_1215.md`](ROOM_BILLING_1215.md)：房间开房计费与后台归一（店主 2026-12-15）
- [`ROOM_CENTER_V8115.md`](ROOM_CENTER_V8115.md)：8.1.15 / 8.1.16 · 房态中心（《浴族系统需求汇总》房态中心 1–4）
- [`ROOM_CONFIG_1218.md`](ROOM_CONFIG_1218.md)：房间配置只在价格表一处：前台看「开法」，不再看业态（店主 2026-12-18）
- [`ROOM_FL_V8357.md`](ROOM_FL_V8357.md)：8.3.57 一线几条按需求方（店主 2026-12-04 FL2–FL6）
- [`ROOM_PRICE_TABLE.md`](ROOM_PRICE_TABLE.md)：房间价格表：后台一张表、照店里的表导入、前台跟着改（店主 2026-12-16）
- [`ROOM_TERMINAL.md`](ROOM_TERMINAL.md)：包房技师终端（第 1 批）
- [`ROOM_WAITS.md`](ROOM_WAITS.md)：项目配可用房间、排队等房（《1206 需求》第五批：1206-05）
- [`SPACES.md`](SPACES.md)：空间台账（RQ-004 第一段，v0.7.14）
- [`STAFF_MP.md`](STAFF_MP.md)：员工小程序 · 汤崎 WCP（店主 2026-11-27 立项）
- [`STOCK_CYCLES.md`](STOCK_CYCLES.md)：台面日耗品、称重与盘点 / 对账提醒（v0.7.13，Batch 4 收尾）
- [`STORE_APPS.md`](STORE_APPS.md)：门店应用：PWA、安卓「柚子门店」、Windows 外壳
- [`STUDIO_DEVICE.md`](STUDIO_DEVICE.md)：工作台：11 寸目标设备、文字入口、后台菜单同步（8.4.x）
- [`STUDIO_FREE_EDIT.md`](STUDIO_FREE_EDIT.md)：工作台元素自由编辑（8.4.x）
- [`STUDIO_IMAGES.md`](STUDIO_IMAGES.md)：工作台：导入图片嵌进版面、英文页面不留中文（8.4.x）
- [`STUDIO_MP.md`](STUDIO_MP.md)：工作台 · 小程序的版面格式（8.1.2，给小程序线）
- [`SUPPLIER_SETTLEMENT.md`](SUPPLIER_SETTLEMENT.md)：供应商结算与库存采购收尾（v0.7.12，RQ-002 第二步）
- [`TECHNICIANS_V8115.md`](TECHNICIANS_V8115.md)：8.1.16 技师：钟房搜索与筛选、排位播报、技师管理
- [`TECH_1213.md`](TECH_1213.md)：技师需求汇总 · 功能优化 1（12.13）
- [`TECH_1216.md`](TECH_1216.md)：技师板块优化方案：钟房看板、候钟大屏、对客照片墙（店主 2026-12-16）
- [`TECH_COMMISSION_1208.md`](TECH_COMMISSION_1208.md)：汤崎技师项目与提成同步（12.08）：等级两档、分钟单价提成、泡池准备期、项目时长与分类快捷键
- [`TECH_DEPT_1208.md`](TECH_DEPT_1208.md)：技师部前端需求汇总（12.08）：验收单
- [`TECH_MOBILE.md`](TECH_MOBILE.md)：技师手机端（WCP 应用工作台 + 汤崎 OA 小程序）
- [`TECH_RANKING.md`](TECH_RANKING.md)：技师榜单（店主 2026-11-24《技师榜单模块需求说明》）
- [`TECH_V1202.md`](TECH_V1202.md)：技师 12.02：整班上下班、撤销调位、看技师电话、超时统计、员工端请假
- [`TEST_AUDIT.md`](TEST_AUDIT.md)：用例体检（2026-11-18，工程治理三期）
- [`TICKET_PICK.md`](TICKET_PICK.md)：结账时按实际定票种（《1206 需求》第四批：1206-06 / 07 / 08）
- [`TRAINING.md`](TRAINING.md)：员工培训（店主 2026-11-25，8.1.36）
- [`V8138.md`](V8138.md)：8.1.38–8.1.41：店主 2026-11-25 的三份需求
- [`V8139.md`](V8139.md)：8.1.39 餐饮新店：《餐饮新店新系统功能需求文档》R1–R16 与菜品配置两条
- [`V8139_DINING_B.md`](V8139_DINING_B.md)：8.1.39（餐饮 B）：分时段停售、档口按时段、菜单小分类、明细标单价、同组只看餐饮
- [`V8140.md`](V8140.md)：8.1.40 会员券务与 8.1.37 留下的新需求
- [`V8140_B.md`](V8140_B.md)：8.1.40（B）：房态排序与过夜筛选、排位调到某人前面、一次派多张手牌
- [`V8141.md`](V8141.md)：8.1.41 自定义轮班周期与成本卡
- [`V8141_ROTA.md`](V8141_ROTA.md)：8.1.41（轮班）：自定义轮班周期
- [`V8142_PETTY.md`](V8142_PETTY.md)：8.1.42 · 备用金合并：零采备用金并进备用金
- [`V8144_CASHIER.md`](V8144_CASHIER.md)：8.1.44（收银台）：《前台系统开发》里收银台的六条
- [`V8144_FRONTDESK.md`](V8144_FRONTDESK.md)：8.1.44（前台 B）：已发券改条件、混合支付、同行组建与拆分、房态显示预约、买单时查会员
- [`V8212_APPROVALS_PURCHASING.md`](V8212_APPROVALS_PURCHASING.md)：8.2.12 · 报销不再自动通过；采购按单号直达与排序
- [`V8213_SELF_PURCHASE.md`](V8213_SELF_PURCHASE.md)：8.2.13 · 采购：无供应商自购
- [`V8214_GF_ROLES.md`](V8214_GF_ROLES.md)：8.2.14 · 业财法：角色映射可改、变更记录、提交时快照审批人
- [`V8215_GF_CONFIG.md`](V8215_GF_CONFIG.md)：8.2.15 · 业财法：流程与阈值后台可改、试算
- [`V8216_GF_EXPORT.md`](V8216_GF_EXPORT.md)：8.2.16 · 业财法与审批中心导出；微信特批登记时必传 OK 截图
- [`V8217_EXPENSE_UNIFY.md`](V8217_EXPENSE_UNIFY.md)：8.2.17 · 报销统一成一套：WCP 发起 / 查看，业财法审批与执行
- [`V82219_WATER_BAR.md`](V82219_WATER_BAR.md)：8.2.19 水吧：首杯免费、赠标签、取餐叫号
- [`V8221_CASHIER.md`](V8221_CASHIER.md)：8.2.1 批 1：收银台（单项打折、一键快捷键、经办人前置与改价标记、换牌规则、手牌押金）
- [`V82220_LEISURE.md`](V82220_LEISURE.md)：8.2.20 休闲娱乐：网吧、桌球按台位计时、单独收费
- [`V82227_DESK_IMPROVE.md`](V82227_DESK_IMPROVE.md)：8.2.27 前台改良：按人数发牌、结账记录搜索、POS 参考号查重
- [`V82227_DESK_UI.md`](V82227_DESK_UI.md)：8.2.27 前台界面：区域状态、最近发牌、应收大字
- [`V82227_HOTKEYS.md`](V82227_HOTKEYS.md)：8.2.27 前台快捷键：全部操作键盘完成
- [`V82227_POOL.md`](V82227_POOL.md)：8.2.27 男汤 / 女汤泡池：刷客人手牌、刷技师工牌下单
- [`V82227_TAG_EXCEPTIONS.md`](V82227_TAG_EXCEPTIONS.md)：8.2.27 未交回、挂失手牌清单
- [`V8222_TECHNICIANS.md`](V8222_TECHNICIANS.md)：8.2.2 技师：扩钟、一报多、退技师、换项目、休假、状态、统计与导入
- [`V8223_FRONTDESK.md`](V8223_FRONTDESK.md)：8.2.3 前台：发卡台与全店（客人类别、偏好、客诉台账、拥挤与高风险提示、技师预约权限、跳转明细、同行移出、补单）
- [`V8224_DINING.md`](V8224_DINING.md)：8.2.4 餐饮：分组默认档口、临时项目进厨房、包房房型、服务费门店默认、返台、公司承担
- [`V8227_AWAY_LOCK.md`](V8227_AWAY_LOCK.md)：8.2.7 收银台「锁牌外出」：锁牌最多 4 小时，锁之前先收预售
- [`V8228_DINING_MEALS.md`](V8228_DINING_MEALS.md)：8.2.8 餐厅：入口刷手牌、含餐抵扣、裸票时段价、餐台与餐包
- [`V8230_CASHIER.md`](V8230_CASHIER.md)：8.2.30 收银合并：港元现金、收银申请、交班盲点、餐饮补全
- [`V8232_PROCUREMENT.md`](V8232_PROCUREMENT.md)：8.2.32 · 采购链路：到货补发闭环、拒收后处理、采购单数量拆解与表单提示
- [`V8232_WCP.md`](V8232_WCP.md)：8.2.32 · WCP：冲正二次确认、分摊表冻格、员工账号筛选、组织架构管理、打卡围栏、移动端排版
- [`V8233_DESK_LAYOUT.md`](V8233_DESK_LAYOUT.md)：8.2.33 发卡台 / 收银台布局主次、收银台补单台与项目操作
- [`V8237_ROOM_CENTER.md`](V8237_ROOM_CENTER.md)：8.2.37 房态中心改造（6 项）
- [`V8238_MALL_REORDER.md`](V8238_MALL_REORDER.md)：8.2.38 采购商城：按原单再提、终止的不能再提
- [`V8241_ACCOUNTS.md`](V8241_ACCOUNTS.md)：8.2.41 账号与组织：账号就是手机号、新建部门自带岗位、保安部与技术支持部、停用旧账号
- [`V8242_APP_WORKBENCH.md`](V8242_APP_WORKBENCH.md)：8.2.42 起 · WCP 应用工作台：柚子饭堂、安保巡场并进 WCP，网页 WCP 只留后台
- [`V8243_CANTEEN_TERMINAL.md`](V8243_CANTEEN_TERMINAL.md)：8.2.43 饭堂门口终端（店主 2026-11-30）
- [`V8244_WCP_APP_PERMS.md`](V8244_WCP_APP_PERMS.md)：8.2.44 柚子饭堂、巡场的职责改按 WCP 岗位（店主 2026-11-30）
- [`V8246_GF_FENCES_QR.md`](V8246_GF_FENCES_QR.md)：8.2.46 业财法审批接「确认作废」、staff 域名的扫码校验文件（员工小程序线 2026-12-01）
- [`V8247_CANTEEN_RETIRE.md`](V8247_CANTEEN_RETIRE.md)：8.2.47 · 柚子饭堂网页与饭堂账号停用（WCP 应用工作台第 4 批）
- [`V830_ACADEMY_HUMANITIES.md`](V830_ACADEMY_HUMANITIES.md)：学堂人文课：世界哲学史 · 世界艺术史（店主 2026-12-01）
- [`WALLET_LOTS.md`](WALLET_LOTS.md)：储值按每笔充值分开扣、分开退（店主 2026-12-22 至 12-25）
- [`WAREHOUSES.md`](WAREHOUSES.md)：两级库存：总仓 + 部门小仓（v0.7.11，RQ-002 第一步）
- [`WATER_DRINKS.md`](WATER_DRINKS.md)：水吧饮品：单独的编辑弹窗、温度与糖度、水吧饮品表（店主 2026-12-15）
- [`WEBSITE.md`](WEBSITE.md)：柚子官网（店主 2026-11-24）
- [`WORKBENCH_V811.md`](WORKBENCH_V811.md)：UI 工作台（8.1.1–8.1.2）：设计师在系统里直接改版面
- [`YUZU_REQ_V8115.md`](YUZU_REQ_V8115.md)：8.1.15 追加 ·《浴族系统需求汇总》：对照现状与做法
- [`YUZU_REQ_V8117.md`](YUZU_REQ_V8117.md)：8.1.17 ·《浴族系统需求汇总》整体样式与没做完的部分
- [`YUZU_REQ_V820.md`](YUZU_REQ_V820.md)：8.1.15–8.1.18 回测整改（《浴族系统 8.1.15–8.1.18 回测问题汇总与 PR 拆分》）

## 部署、发版与环境

- [`DEMO_DATA.md`](DEMO_DATA.md)：演示数据（飞书需求 RQ-007，v0.7.18 定稿）
- [`DEPLOY_MAC_MINI.md`](DEPLOY_MAC_MINI.md)：Mac mini 部署手册
- [`DEPLOY_TEST_SERVER.md`](DEPLOY_TEST_SERVER.md)：测试服部署手册（阿里云深圳）
- [`DEPLOY_WEBSITE.md`](DEPLOY_WEBSITE.md)：柚子官网部署手册（yuzusystem.xyz；给 Codex）
- [`EVALUATION.md`](EVALUATION.md)：上线评测说明（v0.7.21 · 初期开发收口）
- [`RELEASE_V800.md`](RELEASE_V800.md)：正式版 8.0.0：发版前的检查与环境安排
- [`RELEASE_V810.md`](RELEASE_V810.md)：8.1.0：切到 8.1 的准备
- [`TRIAL_RUN.md`](TRIAL_RUN.md)：上线前全流程试跑清单（8.0.7）

## 小程序线（Gemini 维护）

- [`DEPLOY_GATEWAY.md`](DEPLOY_GATEWAY.md)：小程序网关部署手册（阿里云深圳；小程序线）
- [`MINIPROGRAM.md`](MINIPROGRAM.md)：微信小程序（设计稿；店主 2026-11-03 立项并确认）
- [`MP_COUPONS.md`](MP_COUPONS.md)：小程序第二期 2c：线上领券（设计稿与实现；小程序线，2026-11-04）
- [`MP_PHASE3.md`](MP_PHASE3.md)：小程序第三期：到期提醒、邀请好友、扫码点餐、预约（设计稿；小程序线，2026-11-04）
- [`MP_PRIVACY.md`](MP_PRIVACY.md)：小程序「用户隐私保护指引」草稿（店主在小程序后台照填；小程序线）
- [`MP_RECHARGE.md`](MP_RECHARGE.md)：小程序第二期：线上充值（设计稿；小程序线，2026-11-04）

## 排期、规划、调研与路线图分卷（当时的计划与记录，不随代码更新）

- [`ERP_FINANCE_LEGAL_PLAN.md`](ERP_FINANCE_LEGAL_PLAN.md)：ERP 财务与法务审批 · 开发规划与排期
- [`GOVERNANCE_NOTES.md`](GOVERNANCE_NOTES.md)：学习记录 ·《如何用 AI 长期开发一个复杂项目》与配套开源工具
- [`ROADMAP_HISTORY.md`](ROADMAP_HISTORY.md)：路线图历史分卷（2026-10 至 2026-12 上旬，从 ROADMAP.md 原样搬出）
- [`ROADMAP_MIGRATIONS.md`](ROADMAP_MIGRATIONS.md)：迁移号登记分卷（017 起，从 ROADMAP.md 第 7 节原样搬出）
- [`SCHEDULE_FINISH.md`](SCHEDULE_FINISH.md)：排期收尾（v0.7.28 设计稿）
- [`SCHEDULE_V8020.md`](SCHEDULE_V8020.md)：8.0.20–8.0.22 排期 · 原来「店主说要才做」的那一批
- [`SCHEDULE_V811.md`](SCHEDULE_V811.md)：8.1.1–8.1.2 排期（店主 2026-11-15）

## 交接说明（发版当时的快照，不随代码更新；与专题文档不一致时以专题文档为准）

- [`HANDOFF_ALLINPAY.md`](HANDOFF_ALLINPAY.md)：通联支付与全电发票上线：交给本机 AI 的配置、联调与验收交接
- [`HANDOFF_CONCIERGE_LINKS.md`](HANDOFF_CONCIERGE_LINKS.md)：管家服务同源联动交接（PR #99）
- [`HANDOFF_CONCIERGE_MEMBER_CARE.md`](HANDOFF_CONCIERGE_MEMBER_CARE.md)：管家部会员情况与好评中心交接
- [`HANDOFF_CUSTOMER_LOCAL.md`](HANDOFF_CUSTOMER_LOCAL.md)：客户部接入 Yuzu · 独立 PR 交接
- [`HANDOFF_DISH_SKU.md`](HANDOFF_DISH_SKU.md)：菜品 SKU 表：验收交接（给测试 AI）
- [`HANDOFF_EMENU.md`](HANDOFF_EMENU.md)：电子菜单与平板点餐：验收交接（给测试 AI）
- [`HANDOFF_FRONTLINE_V830.md`](HANDOFF_FRONTLINE_V830.md)：v8.3.0 交接说明 · 前端线：收银台、发卡台、点单三页整页换新
- [`HANDOFF_FRONTLINE_WAVE2.md`](HANDOFF_FRONTLINE_WAVE2.md)：前端线第二波交接说明 · 房态、钟房整页换新，收银台第一波收尾
- [`HANDOFF_FRONTLINE_WAVE3.md`](HANDOFF_FRONTLINE_WAVE3.md)：前端线第三波交接说明 · 一线页面全部做完，剩下的交主线
- [`HANDOFF_G2.md`](HANDOFF_G2.md)：G2 提测交接 · S2 到店与未结手牌
- [`HANDOFF_G2_BATCH2.md`](HANDOFF_G2_BATCH2.md)：G2 · Batch 2 收口提测交接（2.1 – 2.4d）
- [`HANDOFF_G3.md`](HANDOFF_G3.md)：G3 提测交接 · S3 收银结账、门票跳档、团购防重、交班与双口径日结（G3A / G3B）
- [`HANDOFF_GOV1.md`](HANDOFF_GOV1.md)：工程治理一期 交接说明 · 文档收拢与护栏
- [`HANDOFF_GOV2.md`](HANDOFF_GOV2.md)：工程治理二期 交接说明 · 代码瘦身与代码规范
- [`HANDOFF_GOV3.md`](HANDOFF_GOV3.md)：工程治理三期 交接说明 · 测试分层与界面规范
- [`HANDOFF_GR1.md`](HANDOFF_GR1.md)：G-R1 提测交接 · R1.2 资金轨：先开班、优惠 / 免单与降档授权、反结账口径与时限（v0.4.0）
- [`HANDOFF_MP1.md`](HANDOFF_MP1.md)：小程序第一期交接 · MP1：yuzu 小程序端口与接口、后台「微信小程序」、小程序网关、小程序页面
- [`HANDOFF_MP2A.md`](HANDOFF_MP2A.md)：交接：小程序第二期 2a 线上充值、2b 对账（小程序线）
- [`HANDOFF_MP2C.md`](HANDOFF_MP2C.md)：交接：小程序第二期 2c 线上领券、2d 原路退回（小程序线）
- [`HANDOFF_MP3A.md`](HANDOFF_MP3A.md)：交接：小程序第三期 3a 到期提醒、解绑满 3 年清除（小程序线）
- [`HANDOFF_MP3BCD.md`](HANDOFF_MP3BCD.md)：交接：小程序第三期 3b 邀请好友、3c 扫码点餐、3d 预约技师与派对房（小程序线）
- [`HANDOFF_MP_GEMINI.md`](HANDOFF_MP_GEMINI.md)：小程序线交给 Gemini（店主 2026-11-15）
- [`HANDOFF_MP_RQ014.md`](HANDOFF_MP_RQ014.md)：小程序线 RQ-014 交接说明 · 接主线 8.0.4 会员整改
- [`HANDOFF_MP_STUDIO.md`](HANDOFF_MP_STUDIO.md)：小程序线交接说明 · UI 工作台版面渲染组件与定时发布刷新（8.1.2）
- [`HANDOFF_STAFFMP1.md`](HANDOFF_STAFFMP1.md)：v8.2.26 交接说明 · 员工小程序「汤崎 WCP」第一版
- [`HANDOFF_STAFFMP2.md`](HANDOFF_STAFFMP2.md)：员工小程序「汤崎 WCP」第二版交接说明（随主线下一个版本标签发）
- [`HANDOFF_V060.md`](HANDOFF_V060.md)：v0.6.0 交接说明 · 管理后台、岗位权限可调整、会员渠道与等级、按岗位的数据看板
- [`HANDOFF_V070.md`](HANDOFF_V070.md)：v0.7.0 交接说明 · S6 技师第一步：技师名册、挂项目时选技师、技师业绩
- [`HANDOFF_V071.md`](HANDOFF_V071.md)：v0.7.1 交接说明 · S6 技师第二步：钟房看板、轮钟排队、上下钟计时、提成
- [`HANDOFF_V0710.md`](HANDOFF_V0710.md)：v0.7.10 交接说明 · 飞书需求 RQ-005 收尾：8–10 月旧账只读对照；班次跨营业日提醒
- [`HANDOFF_V0711.md`](HANDOFF_V0711.md)：v0.7.11 交接说明 · 飞书需求 RQ-002 第一步：总仓 + 部门小仓两级库存、收货必须有采购单与急采、当月冲销与分工
- [`HANDOFF_V0712.md`](HANDOFF_V0712.md)：v0.7.12 交接说明 · 飞书需求 RQ-002 第二步：退货待供应商确认、预付款与供应商退款、运费、可用天数、批量导入、分岗不兼任、免确认门槛
- [`HANDOFF_V0713.md`](HANDOFF_V0713.md)：v0.7.13 交接说明 · Batch 4 收尾：台面日耗品与称重、每月盘点与供应商对账提醒
- [`HANDOFF_V0714.md`](HANDOFF_V0714.md)：v0.7.14 交接说明 · 飞书需求 RQ-004 第一段：空间台账，客房房间挂接空间
- [`HANDOFF_V0715.md`](HANDOFF_V0715.md)：v0.7.15 交接说明 · 飞书需求 RQ-004 第二段：底图转换
- [`HANDOFF_V0716.md`](HANDOFF_V0716.md)：v0.7.16 交接说明 · 飞书需求 RQ-004 第三段（上）：房态图
- [`HANDOFF_V0717.md`](HANDOFF_V0717.md)：v0.7.17 交接说明 · 飞书需求 RQ-004 第三段（下）：第一级实时位置
- [`HANDOFF_V0718.md`](HANDOFF_V0718.md)：v0.7.18 交接说明 · 飞书需求 RQ-007 演示数据可重复准备 + RQ-008 精简测试与 CI 等待
- [`HANDOFF_V0719.md`](HANDOFF_V0719.md)：v0.7.19 交接说明 · 平面图收尾：派对房等开单即占用（D39）、对客导览、PDF 底图、图纸治理、例外补画轮廓
- [`HANDOFF_V072.md`](HANDOFF_V072.md)：v0.7.2 交接说明 · S5 餐饮：出品档口、点单、厨房出品屏、估清；桌台与不洗浴客人单独结账
- [`HANDOFF_V0720.md`](HANDOFF_V0720.md)：v0.7.20 交接说明 · 收银完善：退款单与券、会员权益（飞书 RQ-006）
- [`HANDOFF_V0721.md`](HANDOFF_V0721.md)：v0.7.21 交接说明 · 初期开发收口：RQ-001 硬件连接接口 v0.1、测试缺口、上线评测说明
- [`HANDOFF_V0722.md`](HANDOFF_V0722.md)：v0.7.22 交接说明 · 代码整理（让项目更轻便）与会员体系 v2 设计稿
- [`HANDOFF_V0723.md`](HANDOFF_V0723.md)：v0.7.23 交接说明 · 会员体系 v2 第一期：等级与会籍全自动
- [`HANDOFF_V0724.md`](HANDOFF_V0724.md)：v0.7.24 交接说明 · 会员体系 v2 第二期：本店权益自动发放
- [`HANDOFF_V0725.md`](HANDOFF_V0725.md)：v0.7.25 交接说明 · 会员体系 v2 第三期：会员折扣、邀请体验与赠送会籍
- [`HANDOFF_V0726.md`](HANDOFF_V0726.md)：v0.7.26 交接说明 · 会员体系收尾：储值退回、线上收款入口、停用 / 换号 / 合并、同行优惠
- [`HANDOFF_V0727.md`](HANDOFF_V0727.md)：v0.7.27 交接说明 · 给小程序线的两处：发券入口「小程序领取」、线上充值的原路退回
- [`HANDOFF_V0728.md`](HANDOFF_V0728.md)：v0.7.28 交接说明 · 排期收尾：把还没完成的开发在这一版做完
- [`HANDOFF_V0729.md`](HANDOFF_V0729.md)：v0.7.29 交接说明 · ERP 采购五项与财务法务审批排期
- [`HANDOFF_V073.md`](HANDOFF_V073.md)：v0.7.3 交接说明 · ERP 独立工作区第一步
- [`HANDOFF_V0730.md`](HANDOFF_V0730.md)：v0.7.30 交接说明 · 审批中心、盘点差异审批、部门数据隔离、急采待补单升级，询价接上需求单与补货建议
- [`HANDOFF_V0731.md`](HANDOFF_V0731.md)：v0.7.31 交接说明 · 合同与法务审查
- [`HANDOFF_V0732.md`](HANDOFF_V0732.md)：v0.7.32 交接说明 · 付款流
- [`HANDOFF_V0733.md`](HANDOFF_V0733.md)：v0.7.33 交接说明 · 员工食堂（柚子饭堂）
- [`HANDOFF_V074.md`](HANDOFF_V074.md)：v0.7.4 交接说明 · S7 客房（G7，资金候选版本）
- [`HANDOFF_V075.md`](HANDOFF_V075.md)：v0.7.5 交接说明 · 客房：v0.7.4 代码审查的修正（资金候选版本）
- [`HANDOFF_V076.md`](HANDOFF_V076.md)：v0.7.6 交接说明 · 收银完善第一步：部门营业额快照、明细转到另一张手牌（资金候选版本）
- [`HANDOFF_V077.md`](HANDOFF_V077.md)：v0.7.7 交接说明 · 飞书需求 RQ-005 第一步：费用报销与备用金每日平账（资金候选版本）
- [`HANDOFF_V078.md`](HANDOFF_V078.md)：v0.7.8 交接说明 · 飞书需求 RQ-005 第二步：部门采购需求单、采购单的图片与规格；v0.7.7 审查修正（资金候选版本）
- [`HANDOFF_V079.md`](HANDOFF_V079.md)：v0.7.9 交接说明 · 飞书需求 RQ-005 第三步：采购台账与四个视图、导出、12 条账目自检
- [`HANDOFF_V800.md`](HANDOFF_V800.md)：v8.0.0 交接说明 · 正式版
- [`HANDOFF_V801.md`](HANDOFF_V801.md)：v8.0.1 交接说明 · 登录按来源 IP 限次与采购组整改
- [`HANDOFF_V8010.md`](HANDOFF_V8010.md)：v8.0.10 交接说明 · 点餐系统（平板电子菜单）
- [`HANDOFF_V8011.md`](HANDOFF_V8011.md)：v8.0.11 交接说明 · 巡场轮次
- [`HANDOFF_V8012.md`](HANDOFF_V8012.md)：8.0.12 · 管家部原生集成交接
- [`HANDOFF_V8013.md`](HANDOFF_V8013.md)：v8.0.13 交接说明 · 电子菜单整改（中英切换、搜索适配键盘、动效）
- [`HANDOFF_V8014.md`](HANDOFF_V8014.md)：v8.0.14 交接说明 · 英文对照表：手填的单引号照字面保存
- [`HANDOFF_V8015.md`](HANDOFF_V8015.md)：v8.0.15 交接说明 · 订单查询、部门项目明细、平板放大与点单密码开关、管家部内网修复
- [`HANDOFF_V8016.md`](HANDOFF_V8016.md)：v8.0.16 交接说明 · 后台整体 UI 优化：动效套件
- [`HANDOFF_V8017.md`](HANDOFF_V8017.md)：v8.0.17 交接说明 · 后台架构重新整理（第一步：后台的一级分组与二级页签）· ERP 采购流程图
- [`HANDOFF_V8018.md`](HANDOFF_V8018.md)：v8.0.18 交接说明 · 整合管家部同源联动（PR #99）· 后台架构重新整理第二步（ERP）
- [`HANDOFF_V8019.md`](HANDOFF_V8019.md)：v8.0.19 交接说明 · 后台架构重新整理第三步：门店的日常入口 · 收尾
- [`HANDOFF_V802.md`](HANDOFF_V802.md)：v8.0.2 交接说明 · 采购单撤回与登记发票串行
- [`HANDOFF_V8020.md`](HANDOFF_V8020.md)：v8.0.20 交接说明 · 进销存做深 + 客房点餐、会员联动房价 · 功能开关都默认开
- [`HANDOFF_V8021.md`](HANDOFF_V8021.md)：v8.0.21 交接说明 · 财务与合同做深 · 对外接口（模拟实现）
- [`HANDOFF_V8022.md`](HANDOFF_V8022.md)：v8.0.22 交接说明 · 多门店、多店多仓、多公司主体、AI 辅助（这一批的收尾版）
- [`HANDOFF_V803.md`](HANDOFF_V803.md)：v8.0.3 交接说明 · 费用预算与进项发票台账
- [`HANDOFF_V804.md`](HANDOFF_V804.md)：v8.0.4 交接说明 · 会员体系整改
- [`HANDOFF_V805.md`](HANDOFF_V805.md)：v8.0.5 交接说明 · 8.0.4 独立验收的四处问题
- [`HANDOFF_V806.md`](HANDOFF_V806.md)：v8.0.6 交接说明 · 付款规则可配
- [`HANDOFF_V807.md`](HANDOFF_V807.md)：v8.0.7 交接说明 · 剩下的开发一版做完（可调的数值、供应链收尾、ERP P2、小项）
- [`HANDOFF_V808.md`](HANDOFF_V808.md)：v8.0.8 交接说明 · 前台整改（钟房、收银、派对房、预约、餐饮、客房）
- [`HANDOFF_V809.md`](HANDOFF_V809.md)：v8.0.9 交接说明 · 安保巡场与员工工作台
- [`HANDOFF_V811.md`](HANDOFF_V811.md)：v8.1.1 交接说明 · AI 辅助换 DeepSeek、UI 工作台第一步（平板电子菜单）
- [`HANDOFF_V8110.md`](HANDOFF_V8110.md)：v8.1.13 交接说明 · 核库转领用、急采后补合同
- [`HANDOFF_V8114.md`](HANDOFF_V8114.md)：v8.1.14 交接说明 · 品牌部的三条（电子菜单）
- [`HANDOFF_V8115.md`](HANDOFF_V8115.md)：v8.1.15 交接说明 · 发卡台与收银台、前台风控、餐饮桌台与菜品管理、深浅主题、退出键
- [`HANDOFF_V8116.md`](HANDOFF_V8116.md)：v8.1.16 交接说明 · 房态中心、技师、会员与主导航分组
- [`HANDOFF_V8117.md`](HANDOFF_V8117.md)：8.1.17 交接说明 ·《浴族系统需求汇总》整体样式与没做完的部分
- [`HANDOFF_V8119.md`](HANDOFF_V8119.md)：v8.1.19 交接说明 · 菜品与顶栏的英文换成品牌部的示例字体（电子菜单）
- [`HANDOFF_V812.md`](HANDOFF_V812.md)：v8.1.2 交接说明 · UI 工作台第二步（卡片模板、组件与变体、员工食堂、给小程序线的格式、定时发布与批注）
- [`HANDOFF_V8120.md`](HANDOFF_V8120.md)：v8.1.20 交接说明 · 库存：出入库台账（导入、导出、下载模板）
- [`HANDOFF_V8121.md`](HANDOFF_V8121.md)：v8.1.21 交接说明 · 管家端去掉「拍消费单」
- [`HANDOFF_V813.md`](HANDOFF_V813.md)：v8.1.3 交接说明 · 代码整洁与网络波动防护
- [`HANDOFF_V814.md`](HANDOFF_V814.md)：v8.1.4 交接说明 · 老浏览器上侧栏划不动、工作台开在哪一档
- [`HANDOFF_V815.md`](HANDOFF_V815.md)：v8.1.5 交接说明 · 平板电子菜单的品牌调整
- [`HANDOFF_V816.md`](HANDOFF_V816.md)：v8.1.6 交接说明 · 平板电子菜单与工作台的二次整改
- [`HANDOFF_V817.md`](HANDOFF_V817.md)：v8.1.7 交接说明 · 餐饮分区与点菜单、三台目标设备
- [`HANDOFF_V818.md`](HANDOFF_V818.md)：v8.1.8 交接说明 · 品牌部的五条（电子菜单）
- [`HANDOFF_V819.md`](HANDOFF_V819.md)：v8.1.9 交接说明 · 零采备用金、库管入库、全局签赠
- [`HANDOFF_V8218.md`](HANDOFF_V8218.md)：v8.2.18 交接说明 · 汤崎学堂（员工培训体系）

## 更新记录分卷

- [`changelog/CHANGELOG-0.x.md`](changelog/CHANGELOG-0.x.md)：变更记录 · v0.x（v0.1.0 – v0.7.33 与首版之前）
- [`changelog/CHANGELOG-8.0.md`](changelog/CHANGELOG-8.0.md)：变更记录 · v8.0.x（v8.0.0 – v8.0.22）
- [`changelog/CHANGELOG-8.1.md`](changelog/CHANGELOG-8.1.md)：变更记录 · v8.1.x（v8.1.0 – v8.1.57）
- [`changelog/CHANGELOG-8.2.md`](changelog/CHANGELOG-8.2.md)：变更记录 · v8.2.x（v8.2.0 – v8.2.47）
- [`changelog/CHANGELOG-8.3.md`](changelog/CHANGELOG-8.3.md)：变更记录 · v8.3.x（v8.3.0 – v8.3.92）
- [`changelog/CHANGELOG-8.4.md`](changelog/CHANGELOG-8.4.md)：变更记录 · v8.4.x（v8.4.0 – v8.4.226）
- [`changelog/README-0.x.md`](changelog/README-0.x.md)：首版时期的 README（v0.x，2026-10 – 2026-11 初）

## 发版记录（每个 PR 一份，在 docs/releases/ 下按 PR 号找；这里只列说明，不逐份列）

- [`releases/README.md`](releases/README.md)：发版记录（每个 PR 一份，合并前写进自己的 PR）

<!-- docs-index:end -->
