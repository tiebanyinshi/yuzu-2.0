# 收银台优惠权限重构（WCP 四层级 + 每单总额统一池 + 券/会员折扣同享开关）

店主 2026-12-27 逐项拍板并确认开发（决策台账见 [`docs/PENDING_DECISIONS.md`](PENDING_DECISIONS.md)「收银台优惠权限重构」一节）。本方案用 WCP 四层级体系替代旧的「前台收银 / 值班经理 / 部门负责人、店总 / 店主」职称与旧限额口径，把单张账单（或合并结账整组）上所有人工优惠纳入同一总额池，按「最低折扣比例 + 可选单笔最高金额」双封顶校核，并为券模板与会员折扣补齐「可与其他优惠同享」开关（同享时严格不折上折、不放大人工优惠基数）。

## 1. WCP 四层级与权限联动

后台「收银台规则」（`CashierRulesCard`）固定展示 WCP 四个层级，不再出现旧职称：

| 层级键 | 展示名称 | 对应 WCP 岗位 | 默认最低折扣 | 默认单笔最高金额 |
| --- | --- | --- | --- | --- |
| `staff` | 部门员工（管理员） | 各部门员工、财务部库管（需在「岗位权限」勾选 `frontdesk.checkout`） | `100%`（不可自批） | 留空（不封顶） |
| `dept_lead` | 部门负责人（高级管理员） | 各部门负责人（不含技术支持部；当场授权须具备 `auth.discount`） | `90%`（最低 9 折） | 留空（不封顶） |
| `gmo` | 总经办成员（高级管理员·跨部门） | 总经办成员（当场授权须具备 `auth.discount`） | `80%`（最低 8 折） | 留空（不封顶） |
| `president` | 总裁（超级管理员） | 总裁（金额固定不限） | `0%`（可免单） | 固定不限（`null`） |

### 权限与兼容规则

1. **发起收银优惠**：校验账号有效权限 `frontdesk.checkout`（由 WCP 岗位默认 + 后台岗位权限微调 + 个人权限微调综合得出）。
2. **当场授权超额优惠**：校验授权人有效权限 `auth.discount`（未勾选 `auth.discount` 的部门负责人即使属于 `dept_lead` 层级也不得授权）。
3. **技术支持部排除（待确认默认）**：`tech.lead` 与 `tech.staff` 保留后台规则配置权，但默认不列入门店前台收银优惠授权人名单，也不允许在前台当场授权 `line_discount` / `ticket_line_discount` / `checkout_discount`（签发与核销双向拦截），且前台自身层级按 `staff` 算（不可自批超额优惠）。
4. **历史未选岗老账号兼容**：当 `staff.position` 为空时，服务端按 `owner → president`、`store_manager → gmo`、`duty_manager → dept_lead`、其余（含 `clerk`）`→ staff` 平滑映射；页面不再展示旧职称。
5. **后台单调校验**：
   - 折扣下限为 0–100 整数，须满足 `staff ≥ dept_lead ≥ gmo ≥ president`；
   - 单笔最高金额为可选非负整数分（不超过 `MAX_COMP_LIMIT_CENTS`）或 `null`（不封顶），总裁固定为 `null`；将 `null` 视为无穷大，须满足 `cap(staff) ≤ cap(dept_lead) ≤ cap(gmo) ≤ cap(president)`（低档不封顶而高档填有限金额视为倒挂，明确拦截）。
6. **存量规则平滑升级**：新版规则以 `discountPolicy` 字段存入 `frontdesk_rules` JSONB（同时保留全部既有押金、汇率、找零、开关、开票码、按摩礼遇等配置）。尚未按 WCP 四层级保存过的存量门店默认启用新默认值（`100 / 90 / 80 / 0`，金额均留空），避免旧 `lineDiscountFloors`（`90 / 70 / 50 / 0`）与旧 `compLimits`（`¥200 / ¥1,000`）污染新口径。

## 2. 双封顶整数算法（前后端共用）

所有算法集中在 [`src/shared/line-discount.ts`](../src/shared/line-discount.ts)（R36 前后端唯一口径），全程使用整数「分」：

- 设本单可人工优惠原价总额为 `baseCents`（分），本单累计人工优惠总额（含本次拟新增/替换后的净额）为 `totalManualDiscountCents`（分），层级规则为 `{ floorPct, maxAmountCents }`：
  - **比例限制**：`totalManualDiscountCents * 100 <= baseCents * (100 - floorPct)`（`floorPct === 0` 时不限比例，`floorPct >= 100` 时只允许 0）；
  - **金额限制**：`maxAmountCents === null || totalManualDiscountCents <= maxAmountCents`；
  - 若 `totalManualDiscountCents > 0` 且 `baseCents <= 0`，直接拒绝；
  - 两者同时满足方在权限内；超出则须由满足双封顶且具备 `auth.discount`（且非技术支持部）的更高层级当场授权，签发与核销双向核验。

## 3. 每单总额统一池（CX03 折后服务费之前）

1. **服务费顺序**：严格沿用 CX03，所有人工优惠与券/会员折扣都在算服务费之前按消费原价核算，扣完再按折后消费算服务费。
2. **计入统一池的人工优惠**：
   - 单项打折 / 改价（`bill_line_discounts`，`tier <> 'auto'` 且非按摩达标免房费行）；
   - 单项赠送（同上且 `final_amount = 0`）；
   - 门票打折 / 改价 / 赠送（`visit_ticket_adjustments`，`kind <> 'downgrade_tier'`）——**取代 2026-12-04 CQ7 的免授权放开**，并入统一池，超额须走 `ticket_line_discount` 当场授权（签发与核销双向核验）；
   - 整单打折 / 整单减免 / 免单（`visit_bill_adjustments` 与结账收款 `discount`）。
3. **餐饮桌台单独结账**：`src/server/modules/tables.ts` 与 `TableCheckoutDialog.tsx` 对 `checkout_discount` 同样套用 WCP 四层级双封顶（按桌台可人工优惠原价总额扣除同享券命中行后核验）。
4. **明确不计入人工优惠且不占额度**：系统自动规则折扣（`tier = 'auto'`：含餐、自助、首杯/水吧赠饮、畅玩券、团队套餐抵扣、按摩礼遇减门票、自动抹零、团员离场会员折）、按摩达标免房费（`room-fees/waive`，对应 `room_fee_charges` 明细行）、公司承担（`auth.companyCharge`）。
5. **可人工优惠原价总额 `baseCents`**：
   - 计入：本单（或合结全组）有效消费明细原价 + 有效门票（含随票餐费/娱乐费）原价 + 有效房费（不含结账前未挂的服务费、`group_package`、`group_min` 行）；
   - 剔除：系统自动规则折扣减额与按摩达标免房费减额、团队套餐覆盖掉的明细/门票/娱乐费、团购券已抵掉的金额、以及已命中可同享会员折扣或可同享店内券的项目原价（既不折上折，也不放大人工优惠上限）；
   - 若剔除后 `baseCents === 0`，不得再做人工优惠。
6. **合结与退项缩水防套利**：
   - 在店对单张手牌做单项打折/赠送或门票打折/赠送时，按该手牌此刻的 `baseCents` 与替换本行后的总人工优惠（含同手牌单牌有效整单调整）校核；
   - 记整单调整（`bill-adjustments.ts`）或最终结账（`checkout.ts`）时，把本次一起结的所有手牌合并计算全组 `baseCents` 与全组总人工优惠；存在整单调整或结账 `discount` 时，核验其授权人层级覆盖**全组总人工优惠**；
   - 即使结账时没有整单调整或 `discount`，若存在有效人工单项折/门票折，且因先打折后退项/转项/拆单或叠加可同享券导致 `baseCents` 缩水、使累计人工优惠超过当时批复过这些人工优惠的**最高有效层级**（各条有效人工单项折/门票折的 `approved_by ?? staff_id` 中的最高层级）在本单可承受的上限，结账时明确拦截报错（`MANUAL_DISCOUNT_POOL_EXCEEDED`），提示撤销部分优惠或请更高层级处理。

## 4. 券模板 & 会员折扣「可与其他优惠同享」开关

1. **数据结构（迁移 `1169`–`1170`）**：
   - `coupon_templates.stackable boolean NOT NULL DEFAULT false`（纳入 `USAGE_KEYS`，已发券模板也可修改并记 `coupon_terms_changed` 审计、即时生效）；
   - `benefits.stackable boolean NOT NULL DEFAULT false`（仅 `category = 'discount'` 时可开启，其余类别归一化为 `false`）；
   - `bill_line_discounts_tier_check` 与 `visit_ticket_adjustments_tier_check` 增量 `OR` 追加 `'staff'`, `'dept_lead'`, `'gmo'`, `'president'`，保留旧键兼容历史行；
   - `yuzu_snapshot_checkout_items` 在存在 `store_coupon`/`member_discount` 与 `discount` 同单时，整单优惠的分摊基数扣除 `coupon_base`（命中的券/会员折扣行），避免同一行既分摊券/会员折扣又分摊整单优惠。
2. **结账与预览规则（前后端一致）**：
   - **无人工优惠时**：与现行逻辑一致（含 M45 自动带出最优会员折扣，店内券与会员折扣之间、次卡与其他减免之间仍保持互斥）。
   - **有人工优惠时**（任意人工单项折/赠、门票人工折/赠、整单调整或结账 `discount`）：
     - `stackable = false` 的店内券 / 会员折扣：整单不可用（预览明确标明原因，服务端结账分别以 `COUPON_NOT_STACKABLE` / `MEMBER_DISCOUNT_NOT_STACKABLE` 拦截）；
     - `stackable = true` 的店内券 / 会员折扣：允许同单使用，且严格不折上折——已打单项人工折/赠或门票人工折/赠的行不进入券/会员折扣适用明细；做整单打折/减免时，被可同享券或可同享会员折扣命中的明细行原价从整单打折基数与人工优惠基数 `baseCents` 中刨除。
3. **自检适配**：`benefitChecks` 仍核对 `member_discount` 对应折扣类权益、有适用明细且不与 `store_coupon` 或另一笔 `member_discount` 同单，放行可同享会员折扣与 `discount` 同单；`frontdeskChecks` 部门营业额快照合计校验天然满足。

## 5. 迁移与回滚

- 正向迁移：`src/server/migrations/1169_cashier_discount_wcp.sql`、`src/server/migrations/1170_cashier_discount_wcp_validate.sql`（`-- yuzu:no-transaction`）。
- 回滚脚本：`docs/rollback/1170_cashier_discount_wcp_validate.down.sql`、`docs/rollback/1169_cashier_discount_wcp.down.sql`（顺序先 1170 后 1169；回滚前须确保没有依赖新层级键的新增未处理记录或按需还原函数与列）。
