# 按摩及助浴项目分类统一方案（需求设计稿）

> **基线版本**：正式服 `v8.5.275`（`b60a43f`，与 `origin/main` 口径一致）
> **状态**：**已拍板定稿**（店主 2026-12-31 确认 `MC1`–`MC5` 全部按推荐方案执行）。
> **文档去向**：直接迁入仓库 `docs/MASSAGE_CATEGORY_UNIFICATION.md`，并将第 7 节条目追加至 `docs/PENDING_DECISIONS.md`、在 Issue #384 占迁移号后按第 6 节分批开发。

---

## 1. 背景与目标

### 1.1 现网痛点（`v8.5.275` 实测审计结论）

1. **同一项目顶着 3 套分类名称**：`price_catalog_entries.section`（全品类价目表板块，如 `SPA`）、`service_items.category`（消费项目/技师技能/正式表/提成/券/报表，如 `SPA身体`）、`item_room_groups`（排房与对客按摩双 APK，如 `SPA` + `SPA头疗`），系统自身还在主动维持三者分裂。
2. **改名与换类到处断链**：改 `service_items.category` 不联动 `technicians.skills`（整类技师瞬间掉技能）、提成映射与券适用分类；改 `item_room_groups` 名称不联动 `guest_massage_config`（对客按摩平板整类消失）；图 3「按正式表顺序」快捷键按钮会写出与点单页签不匹配的失效键。
3. **排房「双闸门 + 双向回写」互相打架**：价目表支持房型（`massage_room_types`）与「房间 → 项目与房间」矩阵并存；单条新增按摩项目不写 `room_group_id` 导致新品排不进房、对客屏不显示；「不限」列导致 `助浴 × 足浴包房` 在页面显示「能做」而运行时被硬拦截。
4. **入口分散、心智负担重**：新增/维护一个按摩项目需在「全品类价目表」「技师项目正式表」「按摩项目分类」「消费项目」「项目与房间」「技师名册」多处切换。

### 1.2 优化目标

- **唯一分类真源**：全系统只维护 **1 套「项目分类」**（以 `id` 为主键），所有下游按 `category_id` 关联，改名处处自动同步。
- **单一排房规则**：砍掉价目表「支持房型」列及双向回写，「房间 → 项目与房间」矩阵成为排房的唯一真相。
- **技师能力细化到单品**：界面按唯一「项目分类」分组提供「全选本类 / 清空本类」，底层按**具体项目 ID** 精准落库，既满足「同类里个别项目不会做」，也彻底消灭「分类改名掉技能」与「未培训新品误派钟」。
- **零侵入兼容外部端**：保留旧字段只读镜像，保证小程序线（`miniprogram/`、`src/server/modules/mp/`）、历史账单、旧提成、SKU 编码无缝过渡。

---

## 2. 核心数据模型

```mermaid
flowchart LR
  Item["具体项目 (service_items)"] -->|"① 必选 1 个 category_id"| Cat["唯一项目分类 (item_room_groups)"]
  Cat -->|"② 排房唯一矩阵 (按门店 / category_id)"| Room["房间类型 (room_categories / room_groups)"]
  Tech["技师档案 (technicians)"] -->|"③ 显式全能开关 或 纯单品 skill_item_ids"| Item
  Cat -->|"④ 按 ID 关联 (改名不断链)"| Down["下游：点单Tab与快捷键 / 对客双APK / 提成板块 / 券 / 商品库"]
  Cat -.->|"⑤ 同事务只读镜像"| Mirror["service_items.category / catalog_category_name (兼容小程序与旧报表)"]
```

### 2.1 唯一「项目分类」主表（沿用并升级 `item_room_groups`，全公司一份）

不另建新表，在现有 `item_room_groups` 上增量扩列（上限维持 40 个，与现有约束一致）：

| 字段 | 类型 | 约束 / 默认值 | 用途 |
|---|---|---|---|
| `id` | `bigserial` | 主键 | **全系统唯一关联键**（替代各处存分类名字符串） |
| `name` | `text` | `1–20` 字，去首尾空格，唯一 | 系统内统一显示的分类名 |
| `sort_order` | `integer` | 默认 `0` | 全系统统一顺序（价目表、项目与房间、点单 Tab、技师分组、对客屏） |
| `venue_scope` | `text` | `room` / `pool_bath` / `bath_care`，默认 `room` | **3 档场所属性**：<br>• `room`：房间/大厅（进「项目与房间」矩阵，房态可排）<br>• `pool_bath`：泡池助浴（仅浴区，不进房，**泡池工作台与泡池权限放行**）<br>• `bath_care`：浴区护理（仅浴区，不进房，泡池工作台不列） |
| `guest_display_name` | `text` | `NULL` 或 `1–20` 字 | 选填对客展示名（如系统叫 `中医`、对客显示 `中式理疗`，替代代码硬编码） |
| `gift_eligible` | `boolean` | 默认 `true` | 是否计入「按摩礼遇（满额减裸票）」与「过夜消费门槛」（替代写死的 15 板块名单） |
| `hotkey` | `text` | `NULL` 或 `'1'`–`'9'`，非空唯一 | 收银台 / 房态选项目的数字快捷键（取代 `settings.item_category_keys` 里的按摩类配置） |
| `product_category_code` | `text` | 默认 `'AM-99'` | 对应的商品库二级类目编码（`AM-01`–`AM-10` / `AM-99`），用于新商品自动归档，不影响已有 SKU 编码 |

> [!NOTE]
> **为什么「默认提成板块」不放进全公司级主表？**
> 提成规则（`commission_versions`）是按门店（`store_id`）独立配置的。分类与提成板块的映射继续存在各店提成规则中，仅把键从「分类名字符串」改为 **`category_id`**（兼容旧版本历史规则按旧键回放）。1 号店新建分类时，后台引导顺手为本店选定提成板块即可。

### 2.2 具体项目（`service_items` & `price_catalog_entries`）

- **唯一归类键**：所有在用且 `technician_required = true` 的按摩及助浴项目，必绑 `service_items.room_group_id`（即 `category_id`，`NOT NULL` 对新建/编辑校验强制生效）。
- **只读镜像列（兼容层，不删列）**：
  - 每次「分类改名」或「项目换分类」，服务端在同一事务内自动将 `service_items.category`、`catalog_category_name` 同步为最新分类名；`catalog_category_code` 保持稳定（`massage.g<id>` 或沿用原 `massage.01`–`16`），`catalog_sort` 跟随分类 `sort_order`。
  - 目的：**小程序线（`src/server/modules/mp/`）、预约页、旧报表、房态 `isDual` 与加钟单钟锁定（`catalog_key`）、开单即占用规则**全部零改动平滑兼容。
  - 若项目换分类且导致提成归属可能变化，写入前照旧追加 `service_item_spec_history` 快照，确保改之前挂的单提成一分不变。
- **价目表条目（`price_catalog_entries`）**：
  - 新增可选列 `room_group_id bigint`（引用 `item_room_groups.id`），`section` 列作为导出与历史兼容镜像同步维护。
  - **废弃 `massage_room_types` 的排房作用与双向回写**（列可先保留只读或后续版本清理，新导入不再写、排房不再读）。
  - **对接主键脱钩分类名**：按摩项的 `price_catalog_links` 与 `price_item_codes` 升级为优先按 **`item_code`（如 `AM0001`）** 匹配，其次按去空格项目名归并；**改分类名或把项目调到别的分类，绝不触发「停用旧项 + 新建新项 + 重发 SKU 编码」**。

### 2.3 房间类型 ↔ 项目分类矩阵（`room_center_rules`，按门店独立）

- **结构升级**：`itemCategories` 与 `itemPreferred` 的值由 `string[]`（分类名）升级为 **`number[]`（`category_id` 列表，兼容读取旧字段过渡）**。
- **单一真相（砍掉双闸门）**：
  - 排房判定 `itemFitsRoom` **只看三层明确规则**：
    1. `venue_scope !== 'room'`（泡池助浴 / 浴区护理）→ 一律不可进房间（含轰趴房，也不允许手动二次确认强行进房）；
    2. 项目若人工显式配置了单项白名单（`room_category_ids` / `room_space_ids`）→ 按单项白名单；
    3. 否则查当前门店「项目与房间」矩阵中该房型列对该 `category_id` 的配置（`preferred` 首选 / `ok` 能做 / `no` 不能做）。
  - **取消模糊的「不限 / 照价目表」隐式状态**：矩阵每列每格显式存为 `首选 / 能做 / 不能做`；新增分类或新增房型时，新格子默认 `不能做`，需哪类房就主动勾开。
  - **大堂项目显式化**：不再靠代码暗地判断 `isLobbyMassageItem`，直接在矩阵里把 `大堂按摩` 这一行的所有非客房房型列设为「能做」即可。

### 2.4 技师 ↔ 能做的项目（`technicians`）

- 新增字段 `all_items boolean NOT NULL DEFAULT false`：显式区分「全店项目都能做」与「按勾选项目」，**彻底消灭「什么都不勾 = 全能」的隐蔽误操作**。
- 业务匹配口径（`servesItem` / `canServe`）：
  - `t.all_items === true` → 全部在用且需技师的项目都能做（仍受等级价格档 `tierByGrade` 校验）；
  - `t.all_items === false` → 仅 `t.skill_item_ids.includes(item.id)` 才可做（数组为空 = 0 项可做，不可派钟）。
- **废弃 `technicians.skills`（`text[]`）作为运行时判断依据**（迁移完平滑只读留存，后续清理）。
- **3 个必备保护**：
  1. `skill_item_ids` 上限从 300 放宽到 500；
  2. 编辑技师保存时，**自动保留该技师名下当前处于「已停用」状态的 `skill_item_ids`**，不因季节性/临时停用再启用而悄悄丢技能；
  3. 技师 Excel 批量导入（`technician-import`）新增选填列「可做项目分类」（按分类展开当前在用项目 ID 写入 `skill_item_ids`），导入完成页提供一键按分类补配入口。

---

## 3. 入口收口与操作流程（3 步闭环）

| 入口 | 所需权限 | 职责 | 变动说明 |
|---|---|---|---|
| **价目与套餐 → 项目分类** | 查看：`settings.manage` 或 `catalog.manage`<br>改分类：`settings.manage`<br>调项目归类：`catalog.manage` | 维护唯一项目分类（增、改名、排序、删空类、场所属性 3 档、对客展示名、按摩礼遇开关、快捷键 1–9）及项目批量调类 | 升格为唯一分类中心；吸收原「正式表」的快捷键配置 |
| **价目与套餐 → 全品类价目表（按摩及助浴）** | `catalog.manage`<br>（顺手勾技师需同时有 `technician.manage`） | 录入/修改/导入/停用具体按摩与助浴项目；下拉直接选「项目分类」；折叠区直接改力道/精油/热疗/泡池准备期/备注 | 去掉「支持房型」列；吸收「消费项目」里按摩的辅助属性；新建保存后提供**「顺手勾选能做的技师」**弹窗（按同分类技师置顶排序） |
| **房间 → 项目与房间** | `settings.manage` | 配置本店各房型列对各 `room` 类项目分类的 `首选 / 能做 / 不能做`；点开行可人工设置单品例外 | 隐藏（或底部灰显锁定）「仅浴区」分类；去掉「改回不限」「照价目表」和 5 行双向同步说明 |
| **技师管理 → 编辑技师** | `technician.manage` | 选模式（`按勾选项目` / `全店项目都能做`）；按唯一项目分类分组展示，「全选本类 / 清空本类」快捷勾选 + 逐项增删 | 与价目表/房间矩阵 100% 同分类、同顺序 |
| **价目与套餐 → 技师项目正式表** | — | **下线移除** | 生效价目表已全面取代 12-08 正式表；快捷键已迁至「项目分类」 |
| **价目与套餐 → 消费项目** | `catalog.manage` | 只管非按摩、非菜品的零散收银项（房费、开台费、零售杂项） | 按摩项目不再在两处重复出现、不再半截只读 |

---

## 4. 全系统下游模块统一口径核对表

| 模块 | 改造前 | 改造后 | 分类改名影响 |
|---|---|---|---|
| **前台 / 房态点单 Tab & 快捷键** | 认 `catalog_category_name`，与正式表快捷键冲突 | 直接读唯一项目分类的 `name`、`sort_order`、`hotkey` | 零成本自动同步 |
| **泡池工作台 & 泡池权限** | `pool.ts` 写死 `= '助浴'`；房态写死排 `massage.08/09` | 认 `venue_scope = 'pool_bath'`（房态仅列 `venue_scope = 'room'`） | 改名不断功能 |
| **按摩礼遇 & 过夜门槛** | 写死 15 个板块名数组 | 认 `room_group_id IS NOT NULL AND gift_eligible = true` | 改名、新增分类自动生效 |
| **跨房型特殊二次确认** | 读 `massageFits` / `massageScopeLabel` | 禁止 `venue_scope !== 'room'`；提示文案读本店房间矩阵该分类的允许房型 | 提示与矩阵 100% 一致 |
| **对客按摩双 APK** | `guest_massage_config` 存分类名 + 硬编码「中医→中式理疗」「含包房」 | 改存 `category_id`；展示名读 `guest_display_name`；包房/休息屏显式勾分类 ID | 改名不断链、不串屏 |
| **技师按分钟提成** | `perMinute.categories` 存 `service_items.category` 字符串 | 各店提成规则键升级为 `category_id`（历史规则保留按名称回放；单品例外如坐洗照旧） | 改名不掉提成板块 |
| **券适用分类** | 存分类名字符串 | 按摩类适用范围改存 `category_id`（兼容已发老券的旧名解析） | 改名不影响核销 |
| **营业额报表** | 按结账快照 `category` 汇总 | 历史结账快照保留当时名称不变；实时/按分类聚合报表可按 `category_id` 合并 | 历史账不串、实时口径统一 |
| **商品库 SKU** | 按 `massage.01–16` 映射写死 `AM-01–09` | 读分类的 `product_category_code`（新建自动归类，已有 SKU 编码永不变） | SKU 编码稳定不变 |
| **小程序线 & 预约 & 技师手机端** | 读 `service_items.category` | 经由后端只读镜像列自动同步，**不改小程序线目录** | 零改动自动显示新名 |

---

## 5. 加锁顺序与并发安全（对齐 `docs/LOCKING.md`）

严格保持与现有 `item-room-groups.ts`、`price-catalog`、`technicians.ts` 同向锁序，不产生反锁环：

1. **增删改项目分类（`item_room_groups`）**：
   `pg_advisory_xact_lock(hashtext('item_room_groups'))` → `item_room_groups` 行（`id` 升序 `FOR UPDATE`）→ 涉及的 `service_items` 行（`id` 升序 `FOR UPDATE`，同事务刷新只读镜像列与 `service_item_spec_history`）→（仅删除分类清理各店矩阵残余时）`lockSettings` → `settings / store_settings`。
   *注：因各店矩阵、对客屏、提成均改按 `category_id` 存，**分类改名不再需要锁 `settings` / `store_settings`**，大幅缩小锁范围！*
2. **新增/编辑单个按摩项目（含换分类）**：
   `lockStoreCatalog` → `price_catalog_sets`（`FOR UPDATE`）→ `price_catalog_entries`（`FOR UPDATE`）→ `item_room_groups`（`FOR SHARE` 核对分类存在）→ `service_items`（`id` 升序 `FOR NO KEY UPDATE`，同事务写 `room_group_id`、镜像列、价格档与 `service_item_spec_history`）。
   *注：彻底移除提交后另起事务的 `runRoomsSync` / `runMassageTypesSync` 双向回写，消除异步同步失败与提示条。*
3. **新建项目后「顺手勾选能做的技师」**：
   独立小事务，按 `technicians.id` 升序 `FOR UPDATE` → 校验项目存在且 `technician_required = true` → 向所选技师 `skill_item_ids` 追加该 `item_id`（去重，上限核对）→ 记审计并唤醒 `wakeGuestMassageCatalogWatchers()`。

---

## 6. 分阶段实施与旧数据清洗口径

> [!IMPORTANT]
> 遵循 `AGENTS.md` 红线：所有迁移只增不改；开工前先在 Issue #384 占迁移号；新外键与 `CHECK` 先 `NOT VALID` 后独立迁移 `VALIDATE`；**绝不修改已结账单据、已入账流水与历史提成**。

### 阶段 1：表结构扩列与存量数据无损清洗（迁移 A + B 校验）

1. **`item_room_groups` 扩列与回填**：
   - `venue_scope`：现有名字为 `助浴` 的回填 `pool_bath`，名字为 `护理` 的回填 `bath_care`，其余回填 `room`。
   - `guest_display_name`：名字为 `中医` 的回填 `'中式理疗'`，其余为 `NULL`。
   - `gift_eligible`：全部默认 `true`。
   - `hotkey`：从 `settings.item_category_keys` 中把能匹配上现有分类名的 1–9 迁入（若冲突则留空不抢）。
   - `product_category_code`：按现有分类名对齐 `AM-01`–`AM-09`（其余 `AM-99`）。
2. **`service_items` 归类收口（先保历史提成）**：
   - 所有 `active AND technician_required AND room_group_id IS NULL` 的项目，按同名匹配（没有则按原 `category` 补建分类，受 40 上限兜底）填满 `room_group_id`。
   - 对当前 `btrim(category) <> g.name` 的项目（例如正式服这批 **`SPA身体` → `SPA` / `SPA头疗`**）：
     1. 先向 `service_item_spec_history` 追加一行旧 `(category, duration_minutes, until_at = clock_timestamp())`（保护迁移前已挂账单的提成）；
     2. 再将 `service_items.category`、`catalog_category_name` 刷齐为 `g.name`。
3. **技师技能无损迁移（零掉技能）**：
   - `technicians` 加 `all_items boolean NOT NULL DEFAULT false`。
   - 存量 `skills = '{}' AND skill_item_ids = '{}'` 的在职/离职技师 → 置 `all_items = true`（保持与升级前「全都能做」100% 一致）。
   - 存量 `skills <> '{}'` 的技师 → 在刷新 `service_items.category` **之前**，把 `skills` 命中的旧 `category` 下当前全部在用需技师项目的 `id` 并入 `skill_item_ids`（去重），保证一位技师都不掉技能！
   - 当时停用、以后重新上架的项目也算（试营业前排查，2026-12-31）：1194 只取了在用的，由 `1199` 按升级前的分类补上；「项目与房间」漏掉的按小时收的足浴包房、轰趴房与填少了的按摩房也由 `1199` 补。
4. **下游配置迁 `category_id`**：
   - **各店「项目与房间」矩阵**：将 `itemCategories` / `itemPreferred` 的分类名数组转为 `category_id` 数组；对原本「不限（`undefined`）」的房型列（如截图里的 `足浴包房`），按升级前实际运行口径显式落定（排除 `venue_scope !== 'room'` 的浴区分类，避免助浴继续显示「能做」；或保留为仅含当前有效房型并提示店主核对）。
   - **各店按分钟提成规则（最新生效版本）**：补建 `categoryIds: Record<string, boardKey>`，按迁移前的旧 `category` 对应关系把每个 `category_id` 映射到对应提成板块（如 `SPA`、`SPA头疗`、`面护`、`中医` → `spa`；`康疗`、`包房足浴` → `care`；`助浴` → `bath`），确保无项目掉出板块。
   - **对客按摩双 APK（`guest_massage_config`）**：将 `roomGroups` / `loungeGroups` 分类名转为 `roomGroupIds` / `loungeGroupIds`（未手工配置的按原关键字展开固化或保留默认逻辑按 ID 落定）。
   - **券模板（`coupon_templates`）**：新增 `scope_category_ids bigint[]`，把命中旧分类名（含 `SPA身体` 对应的 `SPA` / `SPA头疗`）的券同步补入对应 `category_id`，老券照常核销。

### 阶段 2：读写切流与砍掉排房双闸门

- 排房校验（`itemFitsRoom`）、跨房型二次确认、泡池工作台（`pool.ts`）、按摩礼遇（`massage-gift.ts`）、前台点单 Tab 与快捷键（`shared/catalog.ts`）、对客按摩目录（`guest-massage-catalog.ts`）统一切换读唯一 `item_room_groups` 与 `category_id`。
- 价目表（`price-catalog`）切为 `item_code` 优先对接，停止向 `massage_room_types` 双向回写，停止 `room-sync.ts` 异步改写矩阵。

### 阶段 3：后台页面收口与体验升级

- 升级「项目分类」页（加 3 档场所属性、对客展示名、礼遇开关、快捷键列）。
- 升级「全品类价目表（按摩及助浴）」编辑弹窗（下拉读 `item_room_groups`、合并消费项目辅助属性、去掉支持房型、新建保存后引导「顺手勾选能做的技师」）。
- 升级「房间 → 项目与房间」矩阵（过滤仅浴区、取消「不限/照价目表」文案与状态）。
- 升级「编辑技师」技能选择器（显式全能开关 + 纯单品落库 + 保留停用项 ID）及「技师导入」按分类初始化技能。
- 下线「技师项目正式表」独立 Tab（保留接口重定向/只读兼容一个周期后清理）。

### 回滚策略

- 迁移脚本保留 `service_items.category`、`technicians.skills` 与旧 JSON 字段不删列；若上线初发现异常，可直接回退应用版本并按 `docs/rollback/` 撤销新约束，旧代码仍可读回镜像后的 `category` 与原配置（回退前需核对新改过名的分类）。

---

## 7. 已拍板口径（可直接追加至 `docs/PENDING_DECISIONS.md`）

以下整段按 `docs/PENDING_DECISIONS.md` 现行格式撰写，开工时直接追加到文件末尾即可：

```markdown
## 按摩及助浴项目分类统一收口（店主 2026-12-31 拍板，`docs/MASSAGE_CATEGORY_UNIFICATION.md`）

店主 2026-12-31 排查「编辑技师 / 按摩项目分类 / 技师项目正式表 / 全品类价目表 / 房间 → 项目与房间」五个页面的分类不一致问题后，拍板将三套并存分类（价目表板块、消费项目分类、按摩项目分类）与两道排房闸门统一收口为「唯一项目分类主表（按 ID 关联）+ 单一排房矩阵 + 技师纯单品能力」，MC1–MC5 全部按推荐方案执行：

| 编号 | 事项 | 原话 / 做法 | 状态 |
| --- | --- | --- | --- |
| MC1 | 技师「能做的项目」按分类分组快捷勾选，底层纯存具体项目 ID（`skill_item_ids`）+ 显式全能开关（`all_items`） | 技师档案去掉「什么都不勾 = 全都能做」与「全勾一类 = 以后新加项目自动会做」：点「全选本类 / 清空本类」只操作当前在用项目 ID，新上架项目默认不自动开通、新建项目保存后顺手弹窗勾选能做的技师（需 `technician.manage` 权限，无权限则提示通知技师主管）；存量两项皆空的技师迁移置 `all_items = true`，存量 `skills` 展开为对应项目 ID，编辑保存自动保留已停用项目的技能 ID，上限放宽至 500；技师批量导入支持按分类初始化单品技能 | 已定（店主 2026-12-31） |
| MC2 | 取消全品类价目表的「支持房型」列及双向回写，排房唯一以「房间 → 项目与房间」矩阵为准 | 价目表（含 Excel 模板）只维护名称、唯一项目分类、价格、时长、适用宾客及合并进来的辅助属性，不再维护支持房型或回写房间矩阵（旧模板含支持房型列时导入跳过并温和提示）；助浴/护理靠项目分类的三档场所属性（`room` 房厅 / `pool_bath` 泡池助浴 / `bath_care` 浴区护理）在矩阵、房态、泡池权限与跨房型二次确认中统一隔离；保留人工显式设置的单品房间例外，不再由导入隐形生成 | 已定（店主 2026-12-31） |
| MC3 | 统一正式服分类名称并收拢入口，价目表主键与 SKU 编码同分类名脱钩 | 统一采用现行「按摩项目分类」命名（不再保留旧正式表 `SPA身体` 叫法），同时将项目分类 `足浴包房` 改名为 `包房足浴` 避免与房型同名；迁移时先写 `service_item_spec_history` 保护旧提成再同步刷新 `service_items.category` / `catalog_category_name` 只读镜像列（零侵入兼容小程序线、预约、旧报表与加钟规则）；价目表对接与 SKU 编码改为 `item_code` 优先 + 名称归并，改分类名或项目换分类绝不重发 SKU 或破坏技师 `skill_item_ids`；下游（房间矩阵、对客双 APK、各店按分钟提成、券适用分类）全部改按 `category_id` 关联，并补齐分类的「对客展示名」（如 `中医 → 中式理疗`）与「计入按摩礼遇 / 过夜门槛」开关 | 已定（店主 2026-12-31） |
| MC4 | 「房间 → 项目与房间」去掉「不限 / 照价目表」隐式状态，每列每格显式落定为「首选 / 能做 / 不能做」 | 新增分类或房型默认 `不能做`；升级迁移时将当前设为「不限」的房型列（如 `足浴包房`）显式落定为只勾选合理分类（如 `大堂按摩`、`包房足浴`），浴区分类不进矩阵，彻底消除「页面显示能做、运行时拦截」的矛盾 | 已定（店主 2026-12-31） |
| MC5 | 下线「技师项目正式表」独立 Tab，数字快捷键并入「项目分类」页 | 生效价目表已全面取代 12-08 正式表；快捷键 1–9 直接挂在唯一项目分类上维护，前台点单 Tab、快捷键、价目表、房间矩阵、技师分组全部统一名称与顺序；「消费项目」Tab 只保留房费、开台费、零售杂项等非按摩/非菜品收银项 | 已定（店主 2026-12-31） |
```

### 给开发会话的开工清单

1. 基于最新 `origin/main` 拉取 `claude/*` 开发分支（不要在旧工作树 commit 上直接改动）。
2. 将本文档迁入 `docs/MASSAGE_CATEGORY_UNIFICATION.md`，并将上方 `MC1`–`MC5` 追加至 `docs/PENDING_DECISIONS.md`；同步更新 `docs/ROADMAP.md` 与 `docs/LOCKING.md`。
3. 在 [Issue #384（迁移号登记）](https://github.com/tiebanyinshi/yuzu-2.0/issues/384) 评论占两个连续迁移号（建列/数据清洗 + `NOT VALID` 约束一条，`VALIDATE` 一条），按第 6 节三阶段顺序落地并通过第 8 节验收清单。

---

## 8. 验收清单（上线前必测）

- [ ] **改名全链路**：把 `足浴包房` 改名为 `包房足浴` → 价目表、项目与房间矩阵、编辑技师分组、前台点单 Tab、快捷键、对客按摩双 APK、提成计算、按分类限定的券核销**全部无需手工补改且正常生效**。
- [ ] **新增单品全链路**：在价目表新增一个 `SPA` 项目 → 自动归入 `SPA`（`room_group_id` 非空）→ 立刻可排进 SPA 房、立刻出现在对客按摩平板 `SPA` 下、提成自动命中 `SPA·采耳·中医` 板块；未经勾选前不会误派给任何技师；通过新建后弹窗勾选 2 位技师后，仅这 2 位可被派钟。
- [ ] **项目换类不伤旧账与技能**：把某项目从 `SPA` 调到 `SPA头疗` → 排房立刻切到头疗房首选；原本会做该项目的技师依然能做；改类前挂的单提成按旧规则、改类后挂的单按新规则。
- [ ] **场所属性隔离**：`泡池助浴` 分类不出现在「项目与房间」矩阵和房态选项目列表，但泡池工作台与 `technician.pool` 权限可正常派钟（即使把 `助浴` 改名为 `泡池助浴` 依然正常）；康美部跨房型二次确认仍拦截浴区项目。
- [ ] **SKU 与导入稳定**：分类改名后导出价目表再原样导入、切换草稿、整体回滚 → 既有项目 `AMxxxx` SKU 编码与 `service_items.id` 均不变，技师技能不丢失。
- [ ] **停用再启用与技师导入**：某项目临时停用期间编辑保存技师档案，再重新启用该项目 → 技师仍保留该项目的技能；批量导入新技师带分类列 → 正确展开单品技能，未填则明确提示暂未开通技能。
- [ ] **小程序与历史报表回归**：只读镜像列同步正确，小程序预约页、历史结账单营业额报表、反结账、退款单回归全绿。
